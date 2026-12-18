import { connect } from 'react-redux';
import { confirmEmailWithCode } from '../modules/auth/actions';
import EmailConfirmationNotice from '../components/EmailConfirmationNotice/EmailConfirmationNotice';
import { needsEmailConfirmation } from '../util/emailConfirmation';
import { RootState } from '../modules';

export const mapStateToProps = (state: RootState) => {
  const auth: any = state.auth;
  return {
    show: !!(auth && auth.authenticated) && needsEmailConfirmation(auth.data),
  };
};

const mapActionCreators = {
  confirmEmailWithCode,
};

export default connect(mapStateToProps, mapActionCreators)(EmailConfirmationNotice);
